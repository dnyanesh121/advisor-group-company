// Slide images: apni banner images (bina text wali) src/assets/ me rakho
import MutualFundImg from '../assets/BannerImg/MutualFunds.webp';
import InsuranceImg from "../assets/BannerImg/Insurance.jpg";
import LoansImg from "../assets/BannerImg/Loan.webp";
import RealEstateImg from "../assets/BannerImg/RealEstate.webp";
import WebDigitalImg from "../assets/BannerImg/WebDigital.webp";

const slides = [
  {
    id: 1,
    label: 'Insurance:',
    text: 'General insurance, matched to your needs',
    image: InsuranceImg,
    buttonText: "Explore Now",
    href: "https://www.firstadvisorsinsurance.com/"
  },
  {
    id: 2,
    label: 'Mutual Funds:',
    text: 'Invest and help your money grow.',
    image: MutualFundImg,
    buttonText: "Explore Now",
    // href: "https://first-advisor-mutual-fund.netlify.app/"
  },
    {
    id: 3,
    label: 'Loans:',
    text: 'Funding for your next big step',
    image: LoansImg,
    buttonText: "Explore Now",
    // href: "https://first-advisor-loans.netlify.app/"
  },
  {
    id: 4,
    label: 'Real Estate:',
    text: 'Trusted Advice for your next property',
    image: RealEstateImg,
    buttonText: "Explore Now",
    // href: "https://first-advisor-real-estate.netlify.app/"
  },
  {
    id: 5,
    label: 'Web and Digital:',
    text: 'Built to be seen, made to be shared',
    image: WebDigitalImg,
    buttonText: "Explore Now",
    // href: "https://webanddigitalsolutions.ca/"
  },
];

export default slides;